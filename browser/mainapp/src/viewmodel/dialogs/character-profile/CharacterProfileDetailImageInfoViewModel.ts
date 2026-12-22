import { GalleryListItem, ImageInfo } from "../../../fchat/api/FListApi";
import { ObservableBase, observableProperty } from "../../../util/ObservableBase";
import { URLUtils } from "../../../util/URLUtils";
import { ActiveLoginViewModel } from "../../ActiveLoginViewModel";

export class CharacterProfileDetailGalleryInfoViewModel extends ObservableBase {
    constructor(
        private readonly activeLoginViewModel: ActiveLoginViewModel,
        galleryInfo: GalleryListItem
    ) {
        super();

        this.galleryId = galleryInfo.gallery_id;
        this.name = galleryInfo.name;
        this.count = galleryInfo.count;
    }

    @observableProperty
    galleryId: number;

    @observableProperty
    name: string;

    @observableProperty
    count: number;
}


export class CharacterProfileDetailImageInfoViewModel extends ObservableBase {
    constructor(
        private readonly activeLoginViewModel: ActiveLoginViewModel,
        imageInfo: ImageInfo
    ) {
        super();

        const urls = URLUtils.getProfileImageUrls(imageInfo);
        this.thumbnailUrl = urls.thumbnailUrl;
        this.fullUrl = urls.fullUrl;
        this.description = imageInfo.description;
        this.galleryId = imageInfo.gallery_id ?? 0;
    }

    @observableProperty
    thumbnailUrl: string;

    @observableProperty
    fullUrl: string;

    @observableProperty
    description: string;

    @observableProperty
    galleryId: number;

    click() {
        this.activeLoginViewModel.bbcodeSink.webpageClick(this.fullUrl, false, {
            rightClick: false,
            channelContext: null,
            targetElement: null
        });
    }
}
